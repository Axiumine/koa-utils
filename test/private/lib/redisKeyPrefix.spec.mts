/**
 * Tests for private/lib/redisKeyPrefix.mts
 *
 * Unset REDIS_KEY → plain Error naming var. '' = real value (no prefix), returned as is. Read at call time, never at import.
 * Text fixed: reach HTTP client via Koa handler → no env value may sit in it.
 */
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'
import { expect } from 'chai'

import { expectRedisKeyUnset, REDIS_KEY_UNSET_MESSAGE, unsetRedisKey, useRedisKey } from '../../helpers/redisKeyEnv.mjs'

describe('private/lib/redisKeyPrefix', () => {
	useRedisKey()

	it('returns the value of REDIS_KEY as it is', () => {
		process.env['REDIS_KEY'] = 'myapp:'

		expect(redisKeyPrefix()).to.equal('myapp:')
	})

	it('returns an empty string as it is: empty means no prefix, not unset', () => {
		process.env['REDIS_KEY'] = ''

		expect(redisKeyPrefix()).to.equal('')
	})

	it('returns the literal text "undefined" as it is: the zero-loss upgrade for a deployment that ran unset', () => {
		// before 12.0.0 unset gave keys 'undefinedaccess:<uuid>' → REDIS_KEY=undefined keep every session
		process.env['REDIS_KEY'] = 'undefined'

		expect(redisKeyPrefix()).to.equal('undefined')
	})

	it('SECURITY: unset REDIS_KEY throws a plain Error with the fixed text that names the variable', () => {
		unsetRedisKey()
		let caught: unknown

		try {
			redisKeyPrefix()
		} catch (e) {
			caught = e
		}

		expectRedisKeyUnset(caught)
		expect((caught as Error).message).to.include('REDIS_KEY')
		expect(REDIS_KEY_UNSET_MESSAGE).to.include('an empty string means no prefix')
	})

	it('SECURITY: the text of the error holds no value of any other variable', () => {
		// message reach the HTTP client when a Koa handler answer err.message → exact fixed text, whatever the env hold
		unsetRedisKey()
		const names = ['REDIS_PASSWORD', 'REDIS_URL', 'REDIS_USERNAME']
		const saved = names.map((n) => process.env[n])
		process.env['REDIS_PASSWORD'] = 'prefix-spec-password'
		process.env['REDIS_URL'] = 'redis://prefix-spec-user:prefix-spec-pw@host:6379'
		process.env['REDIS_USERNAME'] = 'prefix-spec-user'
		let caught: unknown

		try {
			redisKeyPrefix()
		} catch (e) {
			caught = e
		} finally {
			names.forEach((n, i) => {
				const value = saved[i]
				if (value === undefined) delete process.env[n]
				else process.env[n] = value
			})
		}

		expect((caught as Error).message).to.equal(REDIS_KEY_UNSET_MESSAGE)
		expect(String((caught as Error).stack)).to.not.include('prefix-spec')
	})

	it('is read at each call: a change between two calls shows at once', () => {
		process.env['REDIS_KEY'] = 'one:'
		const first = redisKeyPrefix()
		process.env['REDIS_KEY'] = 'two:'
		const second = redisKeyPrefix()
		unsetRedisKey()

		expect([first, second]).to.deep.equal(['one:', 'two:'])
		expect(() => redisKeyPrefix()).to.throw(REDIS_KEY_UNSET_MESSAGE)
	})
})
