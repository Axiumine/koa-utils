/**
 * Tests for private/dataSources/envDigits.mts
 *
 * envDigits(value) → only string of decimal digits → number, else undefined. Call site pass `process.env['NAME']`.
 *
 * Why exist: 2 callers in dataSources/MariaDB.mts, 2 reasons. envInt (parseInt prefix read) stay for POSTGRESQL_* only.
 * - MARIADB_TIMEOUT did nothing until now (wrong driver option). Now live → prefix read turn '30s' → 30, '1e3' → 1
 *   into real tiny timeout → server abort every statement (max_statement_time 0.001). Malformed value must stay
 *   ignored, like before.
 * - MARIADB_RETRY: prefix read of '1e3' → 1 → retry off, silent. Strict read → malformed = unset → caller give default 5.
 * Strict: no unit, no exponent, no sign, no space, no fraction.
 */
import { envDigits } from '@private/dataSources/envDigits.mjs'
import { expect } from 'chai'

// ---------------------------------------------------------------------------

describe('envDigits', () => {
	it('returns undefined for an unset variable', () => {
		expect(envDigits(undefined)).to.equal(undefined)
	})

	it('returns undefined for an empty variable', () => {
		// Number('') = 0 → loose read would give 0 = "no limit" by accident, not unset.
		expect(envDigits('')).to.equal(undefined)
	})

	it('returns undefined for a value with a unit: parseInt would read its leading digits as a tiny timeout', () => {
		expect(envDigits('30s')).to.equal(undefined)
		expect(envDigits('5s')).to.equal(undefined)
		expect(envDigits('30ms')).to.equal(undefined)
	})

	it('returns undefined for an exponent, a fraction, a hex number and the text of a non-number', () => {
		expect(envDigits('1e3')).to.equal(undefined)
		expect(envDigits('1.5')).to.equal(undefined)
		expect(envDigits('0x10')).to.equal(undefined)
		expect(envDigits('abc')).to.equal(undefined)
		expect(envDigits('undefined')).to.equal(undefined)
		expect(envDigits('Infinity')).to.equal(undefined)
	})

	it('returns undefined for a sign and for white space around the digits', () => {
		expect(envDigits('-5')).to.equal(undefined)
		expect(envDigits('+5')).to.equal(undefined)
		expect(envDigits(' 5')).to.equal(undefined)
		expect(envDigits('5 ')).to.equal(undefined)
		expect(envDigits('5\n')).to.equal(undefined)
		expect(envDigits('1 000')).to.equal(undefined)
	})

	it('returns undefined when anything comes before or after the digits, line breaks included', () => {
		// `^` and `$` anchor the whole text, not a line
		expect(envDigits('x5')).to.equal(undefined)
		expect(envDigits('5x')).to.equal(undefined)
		expect(envDigits('abc\n5')).to.equal(undefined)
		expect(envDigits('5\nabc')).to.equal(undefined)
	})

	it('returns undefined for digits that are not ASCII', () => {
		// Arabic-Indic and fullwidth digits → Number() would not read them either, but never rely on it
		expect(envDigits('٥٠٠٠')).to.equal(undefined)
		expect(envDigits('５０００')).to.equal(undefined)
	})

	it('returns the number of a string of digits', () => {
		expect(envDigits('5000')).to.equal(5000)
		expect(envDigits('1')).to.equal(1)
		expect(envDigits('1234')).to.equal(1234)
	})

	it('keeps an explicit 0 and reads leading zeros as decimal', () => {
		expect(envDigits('0')).to.equal(0)
		expect(envDigits('007')).to.equal(7)
		expect(envDigits('010')).to.equal(10)
	})

	it('returns undefined for digits too large to be exact', () => {
		// 1e20 finite but not safe → isSafeInteger reject it
		expect(envDigits('100000000000000000000')).to.equal(undefined)
		// 400 digits → Number give Infinity
		expect(envDigits('9'.repeat(400))).to.equal(undefined)
	})

	it('keeps the largest safe integer and refuses the next one', () => {
		expect(envDigits(String(Number.MAX_SAFE_INTEGER))).to.equal(Number.MAX_SAFE_INTEGER)
		expect(envDigits(String(Number.MAX_SAFE_INTEGER + 2))).to.equal(undefined)
	})

	it('maps a really unset variable of process.env to undefined', () => {
		// key never set → same path as call site in dataSources/MariaDB
		expect(envDigits(process.env['KOA_UTILS_TEST_ENV_DIGITS_NEVER_SET'])).to.equal(undefined)
	})
})
