import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import sinon from 'sinon'

import { expectRedisKeyUnset, unsetRedisKey, useRedisKey } from '../helpers/redisKeyEnv.mjs'
import { probeSentry } from '../helpers/sentryProbe.mjs'
import { startSentryProbe } from '../helpers/sentryProbeS2.mjs'
import { redisClient as singleton } from '../../dist/dataSources/Redis.mjs'

// Sentry.captureException non-stubbable in ESM.
// Stub instance methods on redisClient (mutable object properties).
// Sentry observed via probeSentry (recording client). Module-load code (env wiring, cluster arm,
// dotenv) re-run through a cache-busting query on the dist import → no connect, no socket opens.

// listeners RedisConnect leave on the singleton → none left for the next spec
const unsetListeners = () => {
	for (const event of ['error', 'ready', 'node-ready']) {
		singleton.removeAllListeners(event)
	}
}

// a 4.x client has no `close` / `destroy`: shadow the prototype method with undefined, give back the way to undo it
const lackMethod = (target: object, name: string) => {
	Object.defineProperty(target, name, { value: undefined, configurable: true, writable: true })
	return () => {
		delete (target as Record<string, unknown>)[name]
	}
}

describe('Redis', () => {
	useRedisKey()

	afterEach(() => {
		sinon.restore()
	})

	it('redisClient is exported', async () => {
		const { redisClient } = await import('../../dist/dataSources/Redis.mjs')
		expect(redisClient).to.exist
	})

	it('RedisConnect attaches error listener and calls connect()', async () => {
		const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
		const connectStub = sinon.stub(redisClient, 'connect').resolves()
		await RedisConnect()
		expect(connectStub.calledOnce).to.equal(true)
	})

	it('error event fires without throwing (Sentry is a no-op without init)', async () => {
		const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
		sinon.stub(redisClient, 'connect').resolves()
		await RedisConnect()
		const err = new Error('redis error')
		redisClient.emit('error', err)
	})

	it('RedisDisconnect calls close() on success', async () => {
		const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
		const closeStub = sinon.stub(redisClient, 'close').resolves()
		await RedisDisconnect()
		expect(closeStub.calledOnce).to.equal(true)
	})

	it('RedisDisconnect swallows "The client is closed" error', async () => {
		const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
		const closed = new Error('The client is closed')
		sinon.stub(redisClient, 'close').rejects(closed)
		// should not throw
		await RedisDisconnect()
	})

	it('RedisDisconnect re-throws other errors', async () => {
		const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
		const err = new Error('network failure')
		sinon.stub(redisClient, 'close').rejects(err)
		let caught: unknown
		try {
			await RedisDisconnect()
		} catch (e) {
			caught = e
		}
		expect(caught).to.equal(err)
	})

	it('RedisDisconnect re-throws non-Error values', async () => {
		const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
		const nonErr = { code: 'CUSTOM' }
		sinon.stub(redisClient, 'close').rejects(nonErr as never)
		let caught: unknown
		try {
			await RedisDisconnect()
		} catch (e) {
			caught = e
		}
		expect(caught).to.exist
	})

	describe('console + Sentry reporting', () => {
		it('RedisConnect logs the attempt and the success, in order, around connect()', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			const info = sinon.stub(console, 'info')
			// deliberate: connect() result unread by RedisConnect → fake returns void, cast past client type
			sinon.stub(redisClient, 'connect').callsFake((async () => {
				// attempt line must already be out when connect() runs
				expect(info.callCount).to.equal(1)
			}) as never)

			await RedisConnect()

			expect(info.args).to.deep.equal([
				['[Redis] Try connect to database... '],
				['[Redis] OK: Redis connection has been established successfully. ']
			])
		})

		it('error event logs "Redis Client Error" with the cause and reports the error to Sentry', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			sinon.stub(redisClient, 'connect').resolves()
			redisClient.removeAllListeners('error')
			await RedisConnect()

			const events = await probeSentry(async () => {
				redisClient.emit('error', new Error('redis down'))
			})

			expect(error.args).to.deep.equal([['Redis Client Error', 'redis down']])
			expect(events).to.deep.equal([{ message: undefined, level: 'error', exceptionMessage: 'redis down' }])
			redisClient.removeAllListeners('error')
		})

		it('error event logs a fixed placeholder, never the value, for a non-Error', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			sinon.stub(redisClient, 'connect').resolves()
			redisClient.removeAllListeners('error')
			await RedisConnect()

			redisClient.emit('error', { socket: { password: 'hunter2' } })

			expect(error.args).to.deep.equal([['Redis Client Error', 'not an Error']])
			redisClient.removeAllListeners('error')
		})

		it('error event carries the cause on stderr when Sentry is absent', async () => {
			// Sentry never init'd in suite → capture no-op → console line only trace of cause
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			sinon.stub(redisClient, 'connect').resolves()
			redisClient.removeAllListeners('error')
			await RedisConnect()

			redisClient.emit('error', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), { code: 'ECONNREFUSED' }))

			expect(error.args).to.deep.equal([['Redis Client Error', 'connect ECONNREFUSED 127.0.0.1:6379']])
			redisClient.removeAllListeners('error')
		})

		it('error event logs the cause of a dual-stack connect failure, an AggregateError with an empty message', async () => {
			// localhost, closed port → Node 20+ emit AggregateError, message '', code ECONNREFUSED → line must not end empty.
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			sinon.stub(redisClient, 'connect').resolves()
			redisClient.removeAllListeners('error')
			await RedisConnect()

			const refused = Object.assign(
				new AggregateError([new Error('connect ECONNREFUSED ::1:6379'), new Error('connect ECONNREFUSED 127.0.0.1:6379')]),
				{ code: 'ECONNREFUSED' }
			)
			redisClient.emit('error', refused)

			expect(error.args).to.deep.equal([
				['Redis Client Error', 'connect ECONNREFUSED ::1:6379; connect ECONNREFUSED 127.0.0.1:6379']
			])
			redisClient.removeAllListeners('error')
		})

		it('RedisDisconnect logs the attempt and the success around close()', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			const info = sinon.stub(console, 'info')
			sinon.stub(redisClient, 'close').callsFake(async () => {
				expect(info.callCount).to.equal(1)
			})

			await RedisDisconnect()

			expect(info.args).to.deep.equal([
				['[Redis] Try close connection to database... '],
				['[Redis] OK: Redis connection has been closed successfully.']
			])
		})

		it('RedisDisconnect on an already closed client logs it, reports nothing, resolves', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			const info = sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			sinon.stub(redisClient, 'close').rejects(new Error('The client is closed'))

			const events = await probeSentry(() => RedisDisconnect())

			expect(info.args).to.deep.equal([['[Redis] Try close connection to database... '], ['[Redis] Client was already closed']])
			expect(error.called).to.equal(false)
			expect(events).to.deep.equal([])
		})

		it('RedisDisconnect on another error logs it, reports it to Sentry and re-throws it', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			const failure = new Error('network failure')
			sinon.stub(redisClient, 'close').rejects(failure)
			let caught: unknown

			const events = await probeSentry(async () => {
				try {
					await RedisDisconnect()
				} catch (e) {
					caught = e
				}
			})

			expect(caught).to.equal(failure)
			// 12.0.0: the line carries the cause, like the connect path (errorMessage)
			expect(error.args).to.deep.equal([['[Redis] Error during disconnection', 'network failure']])
			expect(events).to.deep.equal([{ message: undefined, level: 'error', exceptionMessage: 'network failure' }])
		})

		it('RedisDisconnect treats a non-Error rejection as "other": logged and re-thrown', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			const failure = { message: 'The client is closed' }
			sinon.stub(redisClient, 'close').rejects(failure as never)
			let caught: unknown

			try {
				await RedisDisconnect()
			} catch (e) {
				caught = e
			}

			// duck-typed look-alike must not be swallowed: instanceof Error guard
			expect(caught).to.equal(failure)
			// not an Error → fixed placeholder, never the value
			expect(error.args).to.deep.equal([['[Redis] Error during disconnection', 'not an Error']])
		})

		it('RedisDisconnect logs the cause of a dual-stack failure, an AggregateError with an empty message, never the value', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			const refused = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:6379')]), {
				code: 'ECONNREFUSED',
				password: 'hunter2'
			})
			sinon.stub(redisClient, 'close').rejects(refused)

			await RedisDisconnect().catch(() => undefined)

			expect(error.args).to.deep.equal([['[Redis] Error during disconnection', 'connect ECONNREFUSED ::1:6379']])
		})
	})

	describe('RedisConnect — REDIS_KEY', () => {
		afterEach(() => {
			unsetListeners()
		})

		it('SECURITY: an unset REDIS_KEY rejects with the plain error that names the var, before the socket opens: no connect, no log, no listener', async () => {
			// boot fail loud + early: every session key need the prefix. Never at import: ~70 specs + every consumer import the module.
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			unsetRedisKey()
			const info = sinon.stub(console, 'info')
			const connect = sinon.stub(redisClient, 'connect').resolves()
			unsetListeners()
			let caught: unknown

			try {
				await RedisConnect()
			} catch (e) {
				caught = e
			}

			expectRedisKeyUnset(caught)
			expect(connect.called).to.equal(false)
			expect(info.called).to.equal(false)
			for (const event of ['error', 'ready', 'node-ready']) {
				expect(redisClient.listenerCount(event), event).to.equal(0)
			}
		})

		it('an empty REDIS_KEY is a real value: RedisConnect connects', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_KEY'] = ''
			sinon.stub(console, 'info')
			const connect = sinon.stub(redisClient, 'connect').resolves()

			await RedisConnect()

			expect(connect.calledOnce).to.equal(true)
		})
	})

	describe('RedisConnect — wait for connect()', () => {
		const SHUTDOWN = { message: '[Redis] FAIL: Unable to connect to the database', shutdown: true }
		let saved: string | undefined

		beforeEach(() => {
			saved = process.env['REDIS_CONNECT_TIMEOUT']
			delete process.env['REDIS_CONNECT_TIMEOUT']
		})

		afterEach(() => {
			if (saved === undefined) delete process.env['REDIS_CONNECT_TIMEOUT']
			else process.env['REDIS_CONNECT_TIMEOUT'] = saved
			unsetListeners()
		})

		const pending = () => new Promise<never>(() => {})

		// RedisConnect under fake timers: how it ended, once the clock stood still
		const settle = (run: Promise<unknown>) => {
			const state: { outcome: unknown } = { outcome: 'pending' }
			const done = run.then(
				() => (state.outcome = 'resolved'),
				(e: unknown) => (state.outcome = e)
			)
			return { state, done }
		}

		it('waits 30000 ms by default, then drops the client once and throws the shutdown object', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			sinon.stub(redisClient, 'connect').returns(pending() as never)
			const destroy = sinon.stub(redisClient, 'destroy')
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const { state, done } = settle(RedisConnect())

			await clock.tickAsync(29999)
			expect(state.outcome).to.equal('pending')
			expect(destroy.called).to.equal(false)
			await clock.tickAsync(1)
			await done

			expect(state.outcome).to.deep.equal(SHUTDOWN)
			expect(destroy.calledOnce).to.equal(true)
		})

		it('REDIS_CONNECT_TIMEOUT sets the wait, in milliseconds', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_CONNECT_TIMEOUT'] = '40'
			sinon.stub(console, 'info')
			sinon.stub(redisClient, 'connect').returns(pending() as never)
			sinon.stub(redisClient, 'destroy')
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const { state, done } = settle(RedisConnect())

			await clock.tickAsync(39)
			expect(state.outcome).to.equal('pending')
			await clock.tickAsync(1)
			await done

			expect(state.outcome).to.deep.equal(SHUTDOWN)
		})

		it('a value that is not a run of digits gives the default of 30000 ms, never a prefix of it', async () => {
			// '30s' read by prefix would be 30 ms → boot fail on any slow Redis
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_CONNECT_TIMEOUT'] = '30s'
			sinon.stub(console, 'info')
			sinon.stub(redisClient, 'connect').returns(pending() as never)
			sinon.stub(redisClient, 'destroy')
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const { state, done } = settle(RedisConnect())

			await clock.tickAsync(29999)
			expect(state.outcome).to.equal('pending')
			await clock.tickAsync(1)
			await done

			expect(state.outcome).to.deep.equal(SHUTDOWN)
		})

		it('REDIS_CONNECT_TIMEOUT=0 waits for ever, as before 12.0.0: no timer, no drop, a late connect completes', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_CONNECT_TIMEOUT'] = '0'
			sinon.stub(console, 'info')
			let release: () => void = () => undefined
			sinon.stub(redisClient, 'connect').returns(new Promise<void>((resolve) => (release = resolve)) as never)
			const destroy = sinon.stub(redisClient, 'destroy')
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const { state, done } = settle(RedisConnect())

			expect(clock.countTimers()).to.equal(0)
			await clock.tickAsync(2 ** 31)
			expect(state.outcome).to.equal('pending')
			release()
			await done

			expect(state.outcome).to.equal('resolved')
			expect(destroy.called).to.equal(false)
		})

		it('a connect that answers in time leaves no timer behind and drops nothing', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			sinon.stub(redisClient, 'connect').resolves()
			const destroy = sinon.stub(redisClient, 'destroy')
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

			await RedisConnect()

			expect(clock.countTimers()).to.equal(0)
			expect(destroy.called).to.equal(false)
		})

		it('on a timeout: one Sentry report of the timeout with the wait as data, one drop, the shutdown object, no success line', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_CONNECT_TIMEOUT'] = '20'
			const info = sinon.stub(console, 'info')
			sinon.stub(redisClient, 'connect').returns(pending() as never)
			const destroy = sinon.stub(redisClient, 'destroy')
			const probe = await startSentryProbe()
			let caught: unknown

			try {
				await RedisConnect()
			} catch (e) {
				caught = e
			}
			await probe.flush()
			await probe.stop()

			expect(caught).to.deep.equal(SHUTDOWN)
			expect(probe.texts()).to.deep.equal(['[Redis] connect() did not finish in time'])
			expect(probe.events[0]?.extra).to.deep.equal({ detail: SHUTDOWN.message, connectTimeoutMs: 20 })
			expect(destroy.calledOnce).to.equal(true)
			expect(info.args).to.deep.equal([['[Redis] Try connect to database... ']])
		})

		it('drops a 4.x client, which has no destroy, with disconnect', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_CONNECT_TIMEOUT'] = '10'
			sinon.stub(console, 'info')
			sinon.stub(redisClient, 'connect').returns(pending() as never)
			const disconnect = sinon.stub(redisClient, 'disconnect').resolves()
			const quit = sinon.stub(redisClient, 'quit').resolves()
			const restore = lackMethod(redisClient, 'destroy')
			let caught: unknown

			try {
				await RedisConnect().catch((e: unknown) => (caught = e))
			} finally {
				restore()
			}

			expect(caught).to.deep.equal(SHUTDOWN)
			expect(disconnect.calledOnce).to.equal(true)
			expect(quit.called, 'a quit would queue behind the connect that never ends').to.equal(false)
		})

		it('still throws the shutdown object when the drop itself fails, and logs why', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_CONNECT_TIMEOUT'] = '10'
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			sinon.stub(redisClient, 'connect').returns(pending() as never)
			sinon.stub(redisClient, 'destroy').throws(new Error('The client is closed'))
			let caught: unknown

			await RedisConnect().catch((e: unknown) => (caught = e))

			expect(caught).to.deep.equal(SHUTDOWN)
			expect(error.args).to.deep.equal([['[Redis] Error while dropping the connection', 'The client is closed']])
		})

		it('another rejection of connect() propagates as it is: no report from RedisConnect, no drop', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const cause = new Error('Connection timeout')
			sinon.stub(redisClient, 'connect').rejects(cause)
			const destroy = sinon.stub(redisClient, 'destroy')
			const probe = await startSentryProbe()
			let caught: unknown

			await RedisConnect().catch((e: unknown) => (caught = e))
			await probe.flush()
			await probe.stop()

			expect(caught).to.equal(cause)
			expect(probe.events).to.deep.equal([])
			expect(destroy.called).to.equal(false)
		})

		it('a rejection that is no Error propagates as it is, even a look-alike that carries the text of the timeout', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const lookAlike = { message: '[Redis] connect() did not finish in time' }
			const connect = sinon.stub(redisClient, 'connect')
			const destroy = sinon.stub(redisClient, 'destroy')
			const seen: unknown[] = []

			// callsFake, not rejects(): sinon turn a string or undefined given to rejects() into an Error
			for (const reason of [lookAlike, 'text', undefined]) {
				connect.callsFake((() => Promise.reject(reason)) as never)
				await RedisConnect().catch((e: unknown) => seen.push(e))
			}

			expect(seen).to.deep.equal([lookAlike, 'text', undefined])
			expect(seen[0]).to.equal(lookAlike)
			expect(destroy.called).to.equal(false)
		})

		it('REDIS_CONNECT_TIMEOUT=0: a rejection of connect() propagates as it is too', async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			process.env['REDIS_CONNECT_TIMEOUT'] = '0'
			sinon.stub(console, 'info')
			const cause = new Error('boom')
			sinon.stub(redisClient, 'connect').rejects(cause)
			const destroy = sinon.stub(redisClient, 'destroy')
			let caught: unknown

			await RedisConnect().catch((e: unknown) => (caught = e))

			expect(caught).to.equal(cause)
			expect(destroy.called).to.equal(false)
		})
	})

	describe('RedisConnect — error listener, one Sentry report per outage', () => {
		afterEach(() => {
			unsetListeners()
		})

		// RedisConnect with a connect that answers, a probe on Sentry, console quiet; the emitted errors only
		const connected = async () => {
			const { redisClient, RedisConnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const error = sinon.stub(console, 'error')
			sinon.stub(redisClient, 'connect').resolves()
			unsetListeners()
			await RedisConnect()
			return { redisClient, RedisConnect, error, probe: await startSentryProbe() }
		}

		it('attaches one listener of each kind however many times it runs', async () => {
			const { redisClient, RedisConnect, probe } = await connected()
			await RedisConnect()
			await RedisConnect()
			await probe.stop()

			expect(redisClient.listenerCount('error')).to.equal(1)
			expect(redisClient.listenerCount('ready')).to.equal(1)
			expect(redisClient.listenerCount('node-ready')).to.equal(1)
		})

		it('leaves the error listener of the consumer where it is', async () => {
			const { redisClient, RedisConnect, error, probe } = await connected()
			const mine = sinon.spy()
			redisClient.on('error', mine)
			await RedisConnect()

			redisClient.emit('error', new Error('down'))
			await probe.stop()

			expect(redisClient.listenerCount('error')).to.equal(2)
			expect(mine.calledOnce).to.equal(true)
			expect(error.args).to.deep.equal([['Redis Client Error', 'down']])
		})

		it('logs every error and reports only the first of an outage', async () => {
			// node-redis emit `error` on each failed attempt, about one per 2 s for as long as Redis is down
			const { redisClient, error, probe } = await connected()

			for (const reason of ['down 1', 'down 2', 'down 3']) {
				redisClient.emit('error', new Error(reason))
			}
			await probe.flush()
			await probe.stop()

			expect(error.args).to.deep.equal([
				['Redis Client Error', 'down 1'],
				['Redis Client Error', 'down 2'],
				['Redis Client Error', 'down 3']
			])
			expect(probe.texts()).to.deep.equal(['down 1'])
		})

		it('the client being ready again ends the outage: the next error is reported', async () => {
			const { redisClient, probe } = await connected()

			redisClient.emit('error', new Error('down 1'))
			redisClient.emit('error', new Error('down 2'))
			redisClient.emit('ready')
			redisClient.emit('error', new Error('down 3'))
			redisClient.emit('error', new Error('down 4'))
			await probe.flush()
			await probe.stop()

			expect(probe.texts()).to.deep.equal(['down 1', 'down 3'])
		})

		it('a cluster, which has no ready event, ends the outage with node-ready', async () => {
			const { redisClient, probe } = await connected()

			redisClient.emit('error', new Error('down 1'))
			redisClient.emit('node-ready')
			redisClient.emit('error', new Error('down 2'))
			await probe.flush()
			await probe.stop()

			expect(probe.texts()).to.deep.equal(['down 1', 'down 2'])
		})

		it('a connect or a reconnect attempt does not end the outage: with a wrong password every retry connects, then fails', async () => {
			const { redisClient, probe } = await connected()

			redisClient.emit('error', new Error('down 1'))
			for (const event of ['connect', 'reconnecting', 'end']) {
				redisClient.emit(event)
			}
			redisClient.emit('error', new Error('down 2'))
			await probe.flush()
			await probe.stop()

			expect(probe.texts()).to.deep.equal(['down 1'])
		})

		it('a new RedisConnect call starts a new outage', async () => {
			const { redisClient, RedisConnect, probe } = await connected()

			redisClient.emit('error', new Error('down 1'))
			await RedisConnect()
			redisClient.emit('error', new Error('down 2'))
			await probe.flush()
			await probe.stop()

			expect(probe.texts()).to.deep.equal(['down 1', 'down 2'])
		})
	})

	describe('RedisDisconnect — client versions', () => {
		it('a 4.x client has no close: it quits, gracefully, never disconnects', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			const info = sinon.stub(console, 'info')
			const quit = sinon.stub(redisClient, 'quit').resolves()
			const disconnect = sinon.stub(redisClient, 'disconnect').resolves()
			const restore = lackMethod(redisClient, 'close')

			try {
				await RedisDisconnect()
			} finally {
				restore()
			}

			expect(quit.calledOnce).to.equal(true)
			expect(disconnect.called).to.equal(false)
			expect(info.args).to.deep.equal([
				['[Redis] Try close connection to database... '],
				['[Redis] OK: Redis connection has been closed successfully.']
			])
		})

		it('a 4.x client that is already closed answers the quit with the closed-client text: no-op success', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			const info = sinon.stub(console, 'info')
			sinon.stub(redisClient, 'quit').rejects(new Error('The client is closed'))
			const restore = lackMethod(redisClient, 'close')

			try {
				await RedisDisconnect()
			} finally {
				restore()
			}

			expect(info.args).to.deep.equal([['[Redis] Try close connection to database... '], ['[Redis] Client was already closed']])
		})

		it('a 5.x or 6.x client closes with close, never with the deprecated quit', async () => {
			const { redisClient, RedisDisconnect } = await import('../../dist/dataSources/Redis.mjs')
			sinon.stub(console, 'info')
			const close = sinon.stub(redisClient, 'close').resolves()
			const quit = sinon.stub(redisClient, 'quit').resolves()

			await RedisDisconnect()

			expect(close.calledOnce).to.equal(true)
			expect(quit.called).to.equal(false)
		})
	})

	describe('module load wiring', () => {
		const KEYS = [
			'REDIS_CONNECT_TIMEOUT',
			'REDIS_COMMAND_TIMEOUT',
			'REDIS_OFFLINE_QUEUE',
			'REDIS_IS_CLUSTER',
			'REDIS_URL',
			'REDIS_TLS',
			'REDIS_DB1_HOST',
			'REDIS_DB1_PORT',
			'REDIS_DB2_HOST',
			'REDIS_DB2_PORT',
			'REDIS_DB3_HOST',
			'REDIS_DB3_PORT',
			'REDIS_USERNAME',
			'REDIS_PASSWORD'
		]
		let saved: Record<string, string | undefined>
		let seq = 0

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

		/** Fresh evaluation of dist Redis.mjs; query string defeats the ESM cache. */
		const loadFresh = async () => {
			seq += 1
			return import(`../../dist/dataSources/Redis.mjs?s4fresh=${seq}`)
		}

		// node-redis keep the constructor options on `options` (client) / `_options` (cluster)
		type TClientLike = {
			options?: { url?: string; commandOptions?: unknown; disableOfflineQueue?: unknown }
			_options?: { rootNodes: unknown; defaults: unknown; commandOptions?: unknown }
		}

		const setClusterNodes = () => {
			process.env['REDIS_IS_CLUSTER'] = '1'
			process.env['REDIS_DB1_HOST'] = 'node-a.test'
			process.env['REDIS_DB1_PORT'] = '7001'
			process.env['REDIS_DB2_HOST'] = 'node-b.test'
			process.env['REDIS_DB2_PORT'] = '7002'
			process.env['REDIS_DB3_HOST'] = 'node-c.test'
			process.env['REDIS_DB3_PORT'] = '7003'
		}

		it('without REDIS_IS_CLUSTER it builds a single-node client on REDIS_URL', async () => {
			process.env['REDIS_URL'] = 'redis://single-node.test:6380'

			const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

			expect(redisClient.options?.url).to.equal('redis://single-node.test:6380')
			expect(redisClient._options).to.equal(undefined)
		})

		it('REDIS_IS_CLUSTER other than "1" keeps the single-node client', async () => {
			process.env['REDIS_URL'] = 'redis://single-node.test:6380'
			process.env['REDIS_IS_CLUSTER'] = 'true'

			const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

			expect(redisClient.options?.url).to.equal('redis://single-node.test:6380')
			expect(redisClient._options).to.equal(undefined)
		})

		it('REDIS_IS_CLUSTER=1 builds a cluster over the three DB nodes with credentials and plaintext sockets', async () => {
			setClusterNodes()
			process.env['REDIS_USERNAME'] = 'cluster-user'
			process.env['REDIS_PASSWORD'] = 'cluster-pass'

			const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

			expect(redisClient.options).to.equal(undefined)
			expect(redisClient._options?.rootNodes).to.deep.equal([
				{ url: 'redis://node-a.test:7001' },
				{ url: 'redis://node-b.test:7002' },
				{ url: 'redis://node-c.test:7003' }
			])
			expect(redisClient._options?.defaults).to.deep.equal({
				username: 'cluster-user',
				password: 'cluster-pass',
				socket: { tls: false }
			})
		})

		it('REDIS_IS_CLUSTER=1 with REDIS_TLS=true uses rediss:// roots and TLS sockets', async () => {
			setClusterNodes()
			process.env['REDIS_TLS'] = 'true'

			const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

			expect(redisClient._options?.rootNodes).to.deep.equal([
				{ url: 'rediss://node-a.test:7001' },
				{ url: 'rediss://node-b.test:7002' },
				{ url: 'rediss://node-c.test:7003' }
			])
			expect((redisClient._options?.defaults as { socket: unknown }).socket).to.deep.equal({ tls: true })
		})

		describe('REDIS_COMMAND_TIMEOUT and REDIS_OFFLINE_QUEUE reach the client', () => {
			// client options read at import (the chain deadline is read at call time) → fresh evaluation each
			beforeEach(() => {
				process.env['REDIS_URL'] = 'redis://single-node.test:6380'
			})

			it('single client, nothing set: command timeout 5000, offline queue left on (option absent)', async () => {
				const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

				expect(redisClient.options?.commandOptions).to.deep.equal({ timeout: 5000 })
				expect(redisClient.options).to.not.have.property('disableOfflineQueue')
			})

			it('single client: REDIS_COMMAND_TIMEOUT is the timeout of every command, 0 included', async () => {
				for (const [text, milliseconds] of [
					['250', 250],
					['0', 0]
				] as const) {
					process.env['REDIS_COMMAND_TIMEOUT'] = text

					const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

					expect(redisClient.options?.commandOptions, text).to.deep.equal({ timeout: milliseconds })
				}
			})

			it('single client: text that is not digits falls back to 5000, and a huge value is cut to the longest timer delay', async () => {
				for (const [text, milliseconds] of [
					['abc', 5000],
					['-1', 5000],
					['1.5', 5000],
					[' 250', 5000],
					['', 5000],
					['99999999999', 2_147_483_647]
				] as const) {
					process.env['REDIS_COMMAND_TIMEOUT'] = text

					const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

					expect(redisClient.options?.commandOptions, JSON.stringify(text)).to.deep.equal({ timeout: milliseconds })
				}
			})

			it('single client: only the exact text "false" turns the offline queue off', async () => {
				process.env['REDIS_OFFLINE_QUEUE'] = 'false'

				const off = (await loadFresh()) as { redisClient: TClientLike }

				expect(off.redisClient.options?.disableOfflineQueue).to.equal(true)
				for (const text of ['true', 'FALSE', 'False', '0', 'no', '', ' false']) {
					process.env['REDIS_OFFLINE_QUEUE'] = text

					const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

					expect(redisClient.options, JSON.stringify(text)).to.not.have.property('disableOfflineQueue')
				}
			})

			it('cluster: the timeout is on the cluster, the offline queue switch is a default of every node', async () => {
				setClusterNodes()
				process.env['REDIS_COMMAND_TIMEOUT'] = '250'
				process.env['REDIS_OFFLINE_QUEUE'] = 'false'

				const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

				expect(redisClient._options?.commandOptions).to.deep.equal({ timeout: 250 })
				expect(redisClient._options?.defaults).to.deep.include({ socket: { tls: false }, disableOfflineQueue: true })
			})

			it('cluster, nothing set: timeout 5000 and no offline queue switch among the defaults', async () => {
				setClusterNodes()

				const { redisClient } = (await loadFresh()) as { redisClient: TClientLike }

				expect(redisClient._options?.commandOptions).to.deep.equal({ timeout: 5000 })
				expect(redisClient._options?.defaults).to.deep.include({ socket: { tls: false } })
				expect(redisClient._options?.defaults).to.not.have.property('disableOfflineQueue')
			})
		})

		it('loads the dotenv file of the working directory at import', async () => {
			const probe = 'S4_REDIS_DOTENV_PROBE'
			const dir = mkdtempSync(join(tmpdir(), 'koa-utils-redis-dotenv-'))
			const cwd = process.cwd()
			writeFileSync(join(dir, '.env'), `${probe}=loaded-from-dotenv\n`)
			delete process.env[probe]
			sinon.stub(console, 'log') // dotenv prints an "injecting env" tip

			try {
				process.chdir(dir)
				await loadFresh()
				expect(process.env[probe]).to.equal('loaded-from-dotenv')
			} finally {
				process.chdir(cwd)
				delete process.env[probe]
				rmSync(dir, { recursive: true, force: true })
			}
		})
	})
})
