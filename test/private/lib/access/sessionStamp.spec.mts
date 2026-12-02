/**
 * Tests for private/lib/access/sessionStamp.mts
 *
 * Key shape + TTL + random stamp. Literals pinned on purpose: 'stamp:' prefix, 7862400 (91 d), 3000 ms, 's' / 'r', 32 hex.
 */
import { newStamp, SESSION_STAMP_DEADLINE_MS, STAMP_TTL_SECONDS, userStampKey } from '@private/lib/access/sessionStamp.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'

import { expectRedisKeyUnset } from '../../../helpers/redisKeyEnv.mjs'

const HEX = '0123456789abcdef01234567'

describe('private/lib/access/sessionStamp', () => {
	const savedRedisKey = process.env['REDIS_KEY']

	beforeEach(() => {
		process.env['REDIS_KEY'] = 'app:'
	})

	afterEach(() => {
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	describe('constants', () => {
		it('STAMP_TTL_SECONDS is the 90 day refresh life plus one day', () => {
			expect(STAMP_TTL_SECONDS).to.equal(7862400)
			expect(STAMP_TTL_SECONDS).to.equal(90 * 86400 + 86400)
		})

		it('SESSION_STAMP_DEADLINE_MS is 3000', () => {
			expect(SESSION_STAMP_DEADLINE_MS).to.equal(3000)
		})
	})

	describe('userStampKey', () => {
		it('builds <REDIS_KEY>stamp:<hex> from a hex string', () => {
			expect(userStampKey(HEX)).to.equal(`app:stamp:${HEX}`)
		})

		it('SECURITY: an unset REDIS_KEY throws the plain error that names the var, never the key "undefinedstamp:<hex>"', () => {
			// reset process with var unset wrote 'undefinedstamp:<id>' while session process read 'app:stamp:<id>' → revoke did nothing, silent
			delete process.env['REDIS_KEY']
			let caught: unknown

			try {
				userStampKey(HEX)
			} catch (e) {
				caught = e
			}

			expectRedisKeyUnset(caught)
		})

		it('an empty REDIS_KEY is a real value: the key carries no prefix', () => {
			process.env['REDIS_KEY'] = ''

			expect(userStampKey(HEX)).to.equal(`stamp:${HEX}`)
		})

		it('a bad user id answers its TypeError before REDIS_KEY is read', () => {
			delete process.env['REDIS_KEY']

			expect(() => userStampKey('xyz')).to.throw(TypeError, 'userId must be an ObjectId or a string of 24 hexadecimal digits')
		})

		it('builds the same key from an ObjectId', () => {
			expect(userStampKey(new Types.ObjectId(HEX))).to.equal(`app:stamp:${HEX}`)
		})

		it('lower-cases an upper-case string, so one user has one key', () => {
			expect(userStampKey(HEX.toUpperCase())).to.equal(`app:stamp:${HEX}`)
			expect(userStampKey('ABCDEF012345678901234567')).to.equal('app:stamp:abcdef012345678901234567')
		})

		it('lower-cases what toHexString answers, for any ObjectId-like object', () => {
			expect(userStampKey({ toHexString: () => 'ABCDEF012345678901234567' })).to.equal('app:stamp:abcdef012345678901234567')
		})

		it('accepts every hex digit', () => {
			expect(userStampKey('0123456789abcdef01234567')).to.equal('app:stamp:0123456789abcdef01234567')
			expect(userStampKey('fedcba987654321098765432')).to.equal('app:stamp:fedcba987654321098765432')
		})

		it('reads REDIS_KEY at call time', () => {
			process.env['REDIS_KEY'] = 'other:'

			expect(userStampKey(HEX)).to.equal(`other:stamp:${HEX}`)
		})

		for (const [label, value] of [
			['23 digits', HEX.slice(1)],
			['25 digits', `${HEX}0`],
			['a non-hex digit', `${HEX.slice(1)}g`],
			['a leading space', ` ${HEX}`],
			['a trailing newline', `${HEX}\n`],
			['text before 24 digits', `x${HEX}`],
			['text after 24 digits', `${HEX}x`],
			['the empty string', ''],
			['a 12 character string', 'abcdefghijkl']
		] as const) {
			it(`throws TypeError for ${label}`, () => {
				expect(() => userStampKey(value)).to.throw(TypeError, 'userId must be an ObjectId or a string of 24 hexadecimal digits')
			})
		}

		it('throws TypeError when toHexString answers something that is no id', () => {
			expect(() => userStampKey({ toHexString: () => 'nope' })).to.throw(TypeError)
		})
	})

	describe('newStamp', () => {
		it("starts with 's' for a seed and 'r' for a revoke mark, then 32 hex digits", () => {
			expect(newStamp('s')).to.match(/^s[0-9a-f]{32}$/)
			expect(newStamp('r')).to.match(/^r[0-9a-f]{32}$/)
		})

		it('is 33 characters long', () => {
			expect(newStamp('s')).to.have.lengthOf(33)
			expect(newStamp('r')).to.have.lengthOf(33)
		})

		it('is random: two calls differ, a counter would not', () => {
			const stamps = new Set(Array.from({ length: 50 }, () => newStamp('r')))

			expect(stamps.size).to.equal(50)
		})
	})
})
