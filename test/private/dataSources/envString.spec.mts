/**
 * Tests for private/dataSources/envString.mts
 *
 * envString(value) → value || undefined. Call site pass `process.env['NAME']`.
 *
 * Why exist: template literal `${process.env.X}` turn unset var into truthy string 'undefined' →
 * pg / Sequelize skip own fallback (PG* vars, localhost, no password) → connect as role 'undefined'.
 * Asserts pin exact `undefined`, never falsiness: '' or 'undefined' string would pass a falsy check.
 */
import { envString } from '@private/dataSources/envString.mjs'
import { expect } from 'chai'

// ---------------------------------------------------------------------------

describe('envString', () => {
	it('returns undefined, not the string "undefined", for an unset variable', () => {
		expect(envString(undefined)).to.equal(undefined)
	})

	it('returns undefined for an empty variable', () => {
		expect(envString('')).to.equal(undefined)
	})

	it('returns the value as set', () => {
		expect(envString('db.internal.example')).to.equal('db.internal.example')
	})

	it('keeps a value that only looks like a falsy one', () => {
		expect(envString('0')).to.equal('0')
		expect(envString('undefined')).to.equal('undefined')
	})

	it('maps a really unset variable of process.env to undefined', () => {
		// key never set → same path as call site in dataSources/*
		expect(envString(process.env['KOA_UTILS_TEST_ENV_STRING_NEVER_SET'])).to.equal(undefined)
	})
})
