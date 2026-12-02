/**
 * Tests for private/dataSources/envInt.mts
 *
 * envInt(value) → parseInt(value, 10) → safe integer → number, else undefined. Call site pass `process.env['NAME']`.
 *
 * Why exist: `parseInt('undefined')` = NaN. pg-pool apply own default (10 s idle timeout) only for
 * `undefined`, keep NaN → idle eviction off → pooled clients never closed. So unset / garbage must
 * give exact `undefined`, never NaN. Explicit '0' must stay 0 → consumer can still switch eviction off.
 * parseInt semantic kept for legit input ('12abc' → 12, as before the helper).
 */
import { envInt } from '@private/dataSources/envInt.mjs'
import { expect } from 'chai'

// ---------------------------------------------------------------------------

describe('envInt', () => {
	it('returns undefined, not NaN, for an unset variable', () => {
		expect(envInt(undefined)).to.equal(undefined)
	})

	it('returns undefined for an empty variable', () => {
		expect(envInt('')).to.equal(undefined)
	})

	it('returns undefined for a value that is not a number', () => {
		expect(envInt('abc')).to.equal(undefined)
		expect(envInt('undefined')).to.equal(undefined)
	})

	it('returns the number of a decimal value', () => {
		expect(envInt('1234')).to.equal(1234)
	})

	it('keeps an explicit 0', () => {
		expect(envInt('0')).to.equal(0)
	})

	it('keeps a negative value for the caller to judge', () => {
		expect(envInt('-2')).to.equal(-2)
	})

	it('reads the leading digits like parseInt, base 10', () => {
		expect(envInt('12abc')).to.equal(12)
		expect(envInt('010')).to.equal(10)
	})

	it('returns undefined for a number too large to be exact', () => {
		// 1e20 finite but not safe → isSafeInteger reject it, isFinite would not
		expect(envInt('100000000000000000000')).to.equal(undefined)
		// 400 digits → parseInt give Infinity
		expect(envInt('9'.repeat(400))).to.equal(undefined)
	})

	it('keeps the largest safe integer', () => {
		expect(envInt(String(Number.MAX_SAFE_INTEGER))).to.equal(Number.MAX_SAFE_INTEGER)
	})

	it('maps a really unset variable of process.env to undefined', () => {
		// key never set → same path as call site in dataSources/*
		expect(envInt(process.env['KOA_UTILS_TEST_ENV_INT_NEVER_SET'])).to.equal(undefined)
	})
})
