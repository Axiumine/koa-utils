/**
 * Tests for private/dataSources/redisClientOptions.mts
 *
 * 3 env settings → client options. Strict digits (`envDigits`): '30s' → default, never a 30 ms timeout. '0' = no bound.
 * REDIS_OFFLINE_QUEUE: exact 'false' only, like MARIADB_LOGGING. Connect + command read at call time.
 */
import {
	redisCommandOptions,
	redisCommandTimeout,
	redisConnectTimeout,
	redisQueueOptions
} from '@private/dataSources/redisClientOptions.mjs'
import { expect } from 'chai'

const NAMES = ['REDIS_CONNECT_TIMEOUT', 'REDIS_COMMAND_TIMEOUT', 'REDIS_OFFLINE_QUEUE']

describe('private/dataSources/redisClientOptions', () => {
	let saved: Array<string | undefined>

	beforeEach(() => {
		saved = NAMES.map((n) => process.env[n])
		for (const n of NAMES) delete process.env[n]
	})

	afterEach(() => {
		NAMES.forEach((n, i) => {
			const value = saved[i]
			if (value === undefined) delete process.env[n]
			else process.env[n] = value
		})
	})

	// values that are no run of digits → treated as unset
	const NOT_DIGITS = ['', '30s', '5s', '1e3', '1.5', '-5', '+5', ' 5 ', '0x10', 'abc', 'undefined']

	describe('redisConnectTimeout', () => {
		it('defaults to 30000 ms when unset', () => {
			expect(redisConnectTimeout()).to.equal(30000)
		})

		it('reads a run of digits: 1500, 0 (the old endless wait), 007', () => {
			process.env['REDIS_CONNECT_TIMEOUT'] = '1500'
			expect(redisConnectTimeout()).to.equal(1500)
			process.env['REDIS_CONNECT_TIMEOUT'] = '0'
			expect(redisConnectTimeout()).to.equal(0)
			process.env['REDIS_CONNECT_TIMEOUT'] = '007'
			expect(redisConnectTimeout()).to.equal(7)
		})

		it('gives the default for anything that is not a run of digits, a unit included', () => {
			for (const value of NOT_DIGITS) {
				process.env['REDIS_CONNECT_TIMEOUT'] = value
				expect(redisConnectTimeout(), JSON.stringify(value)).to.equal(30000)
			}
		})

		it('gives the default for digits too long to be an exact number', () => {
			process.env['REDIS_CONNECT_TIMEOUT'] = '99999999999999999999'

			expect(redisConnectTimeout()).to.equal(30000)
		})

		it('does not read REDIS_COMMAND_TIMEOUT', () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '123'

			expect(redisConnectTimeout()).to.equal(30000)
		})

		it('is read at each call', () => {
			process.env['REDIS_CONNECT_TIMEOUT'] = '10'
			const first = redisConnectTimeout()
			process.env['REDIS_CONNECT_TIMEOUT'] = '20'

			expect([first, redisConnectTimeout()]).to.deep.equal([10, 20])
		})
	})

	describe('redisCommandTimeout', () => {
		it('defaults to 5000 ms when unset', () => {
			expect(redisCommandTimeout()).to.equal(5000)
		})

		it('reads a run of digits: 2500, 0 (no bound), 007', () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '2500'
			expect(redisCommandTimeout()).to.equal(2500)
			process.env['REDIS_COMMAND_TIMEOUT'] = '0'
			expect(redisCommandTimeout()).to.equal(0)
			process.env['REDIS_COMMAND_TIMEOUT'] = '007'
			expect(redisCommandTimeout()).to.equal(7)
		})

		it('gives the default for anything that is not a run of digits, a unit included', () => {
			for (const value of NOT_DIGITS) {
				process.env['REDIS_COMMAND_TIMEOUT'] = value
				expect(redisCommandTimeout(), JSON.stringify(value)).to.equal(5000)
			}
		})

		it('gives the default for digits too long to be an exact number', () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '99999999999999999999'

			expect(redisCommandTimeout()).to.equal(5000)
		})

		it('does not read REDIS_CONNECT_TIMEOUT', () => {
			process.env['REDIS_CONNECT_TIMEOUT'] = '123'

			expect(redisCommandTimeout()).to.equal(5000)
		})

		it('is read at each call', () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '10'
			const first = redisCommandTimeout()
			process.env['REDIS_COMMAND_TIMEOUT'] = '20'

			expect([first, redisCommandTimeout()]).to.deep.equal([10, 20])
		})
	})

	describe('redisCommandOptions', () => {
		it('carries the default timeout when unset', () => {
			expect(redisCommandOptions()).to.deep.equal({ timeout: 5000 })
		})

		it('carries the configured timeout', () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '1200'

			expect(redisCommandOptions()).to.deep.equal({ timeout: 1200 })
		})

		it('passes 0 on as 0: node-redis 6 merges its own 5000 ms under the options and only a falsy timeout switches it off', () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '0'

			expect(redisCommandOptions()).to.deep.equal({ timeout: 0 })
		})

		it('keeps the longest timer delay as it is and caps a longer one at it', () => {
			// a client timeout above 2^31-1 ms fire after 1 ms in Node → every command would time out at once
			process.env['REDIS_COMMAND_TIMEOUT'] = '2147483647'
			expect(redisCommandOptions()).to.deep.equal({ timeout: 2147483647 })
			process.env['REDIS_COMMAND_TIMEOUT'] = '2147483646'
			expect(redisCommandOptions()).to.deep.equal({ timeout: 2147483646 })
			process.env['REDIS_COMMAND_TIMEOUT'] = '2147483648'
			expect(redisCommandOptions()).to.deep.equal({ timeout: 2147483647 })
			process.env['REDIS_COMMAND_TIMEOUT'] = '9007199254740991'
			expect(redisCommandOptions()).to.deep.equal({ timeout: 2147483647 })
		})
	})

	describe('redisQueueOptions', () => {
		it('is empty when unset: the offline queue stays on, as it always did', () => {
			const options = redisQueueOptions()

			expect(options).to.deep.equal({})
			expect('disableOfflineQueue' in options).to.equal(false)
		})

		it('switches the offline queue off for the exact text false', () => {
			process.env['REDIS_OFFLINE_QUEUE'] = 'false'

			expect(redisQueueOptions()).to.deep.equal({ disableOfflineQueue: true })
		})

		it('leaves the queue on for every other value: FALSE, 0, no, true, empty, spaces', () => {
			for (const value of ['FALSE', 'False', '0', 'no', 'off', 'true', '', ' false', 'false ']) {
				process.env['REDIS_OFFLINE_QUEUE'] = value
				expect(redisQueueOptions(), JSON.stringify(value)).to.deep.equal({})
			}
		})

		it('is read at each call', () => {
			process.env['REDIS_OFFLINE_QUEUE'] = 'false'
			const first = redisQueueOptions()
			delete process.env['REDIS_OFFLINE_QUEUE']

			expect([first, redisQueueOptions()]).to.deep.equal([{ disableOfflineQueue: true }, {}])
		})
	})
})
